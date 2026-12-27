import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  request: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(),
  showOpenDialog: vi.fn(),
  showSaveDialog: vi.fn(),
  copyFile: vi.fn<(src: string, dst: string) => Promise<void>>(),
  openPath: vi.fn<(path: string) => Promise<string>>(),
  showItemInFolder: vi.fn<(path: string) => void>(),
  writeText: vi.fn<(text: string) => void>(),
  spawn: vi.fn<(command: string, args?: string[], options?: { cwd?: string }) => { on: (event: string, listener: () => void) => void; unref: () => void }>(),
  openExternal: vi.fn<(url: string) => Promise<void>>(),
  webSend: vi.fn(),
  protocolHandlers: new Map<string, (request: { url: string }) => unknown>(),
  privilegedSchemes: [] as Array<Record<string, unknown>>,
  bridges: new Map<string, Record<string, unknown>>(),
  ipcRendererOn: vi.fn(),
  ipcRendererRemoveListener: vi.fn(),
  createdWindows: [] as Array<Record<string, unknown>>,
  windowCtorArgs: [] as Array<Record<string, unknown>>,
  getPathForFile: vi.fn<(file: unknown) => string>(),
  realpath: vi.fn<(p: string) => Promise<string>>(),
  lstat: vi.fn<(p: string) => Promise<{ isDirectory: () => boolean; isSymbolicLink: () => boolean }>>(),
  createReadStream: vi.fn<(p: string) => unknown>(),
  readFile: vi.fn<(p: string) => Promise<string>>(),
  dnsLookup: vi.fn<
    (
      host: string,
      options: { all: true },
    ) => Promise<Array<{ address: string; family: number }>>
  >(),
  httpsRequest: vi.fn<(...args: unknown[]) => unknown>(),
  execFile: vi.fn<(file: string, args: readonly string[], cb: (err: Error | null, stdout: string) => void) => void>(),
}));

vi.mock("electron", () => {
  class FakeWindow {
    webContents = { send: mocks.webSend, on: vi.fn(), setWindowOpenHandler: vi.fn() };
    isDestroyed = () => false;
    on = vi.fn();
    loadURL = vi.fn().mockResolvedValue(undefined);
    close = vi.fn();
    constructor(args: Record<string, unknown>) {
      mocks.windowCtorArgs.push(args);
      mocks.createdWindows.push(this as unknown as Record<string, unknown>);
    }
    static fromWebContents(): FakeWindow {
      return (mocks.createdWindows[0] as unknown as FakeWindow) ?? new FakeWindow({});
    }
  }
  return {
    app: { getPath: () => "/tmp/uwork-test" },
    BrowserWindow: FakeWindow,
    dialog: { showOpenDialog: mocks.showOpenDialog, showSaveDialog: mocks.showSaveDialog },
    ipcMain: {
      handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
        mocks.handlers.set(channel, handler);
      },
    },
    clipboard: { writeText: mocks.writeText },
    shell: { openPath: mocks.openPath, showItemInFolder: mocks.showItemInFolder, openExternal: mocks.openExternal },
    protocol: {
      registerSchemesAsPrivileged: (schemes: Array<Record<string, unknown>>) => {
        mocks.privilegedSchemes.push(...schemes);
      },
      handle: (scheme: string, handler: (request: { url: string }) => unknown) => {
        mocks.protocolHandlers.set(scheme, handler);
      },
    },
    contextBridge: {
      exposeInMainWorld: (key: string, api: Record<string, unknown>) => {
        mocks.bridges.set(key, api);
      },
    },
    ipcRenderer: {
      invoke: async (channel: string, ...args: unknown[]) => {
        const handler = mocks.handlers.get(channel);
        if (handler === undefined) throw new Error(`未注册 ${channel}`);
        return await handler({}, ...args);
      },
      on: mocks.ipcRendererOn,
      removeListener: mocks.ipcRendererRemoveListener,
    },
    webUtils: { getPathForFile: mocks.getPathForFile },
  };
});

vi.mock("../auth", () => ({
  activeAccountId: () => "account-a",
  supervisor: { request: mocks.request, ticket: () => "ticket" },
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    realpath: (p: string) => mocks.realpath(p),
    lstat: (p: string) => mocks.lstat(p),
    readFile: (p: string) => mocks.readFile(p),
    copyFile: (src: string, dst: string) => mocks.copyFile(src, dst),
  };
});

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const realReadFileSync = actual.readFileSync;
  const stubbed = ((p: string, encoding?: unknown) => {
    // 稳定设备标识 Linux 分支兜底桩：machine-id 路径返回确定值，其余透传真实读取
    if (p === "/etc/machine-id" || p === "/var/lib/dbus/machine-id") {
      return "linux-machine-id-test\n";
    }
    return realReadFileSync(p, encoding as BufferEncoding);
  }) as typeof realReadFileSync;
  return {
    ...actual,
    createReadStream: (p: string) => mocks.createReadStream(p),
    readFileSync: stubbed,
  };
});

// 稳定设备标识（Task 20 移交修复）：macOS IOPlatformUUID 桩——登记载荷契约测试用
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    execFile: mocks.execFile,
    spawn: mocks.spawn,
  };
});

const STABLE_DEVICE_ID = "TEST-DEVICE-UUID-0001";

vi.mock("node:dns/promises", () => ({
  default: { lookup: mocks.dnsLookup },
  lookup: mocks.dnsLookup,
}));

vi.mock("node:https", () => ({
  default: { request: mocks.httpsRequest },
  request: mocks.httpsRequest,
}));

vi.mock("node:http", () => ({
  default: { request: mocks.httpsRequest },
  request: mocks.httpsRequest,
}));

import {
  issueKbPreviewSession,
  registerAttachmentIpc,
  registerPreviewScheme,
  registerPreviewStream,
} from "../attachments";
import { toolResultTextOf } from "../chat-event-projection";
import "../../preload";

function response(status: number, body: Record<string, unknown> = {}): Response {
  return status === 204
    ? new Response(null, { status })
    : new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

type Route = (url: string, method: string, body: Record<string, unknown>) => Response | undefined;
let routes: Route[] = [];

function kernelRoute(handler: Route): void {
  routes.unshift(handler);
}

/** 内核请求记录（url/method/解析后 body），供断言 grant/owner 形状。 */
function kernelCalls(): Array<[string, string, Record<string, unknown>]> {
  return mocks.request.mock.calls.map(([url, init]) => {
    const raw = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    return [url as string, String(init?.method ?? "GET"), raw];
  });
}

async function invoke(
  channel: string,
  ...args: unknown[]
): Promise<{ status: number; body: Record<string, unknown>; [key: string]: unknown }> {
  const handler = mocks.handlers.get(channel);
  if (handler === undefined) throw new Error(`未注册 ${channel}`);
  return ((await Promise.resolve(handler({}, ...args))) ??
    {}) as { status: number; body: Record<string, unknown> };
}

/** 预览流处理器的同步调用（Response）。 */
async function previewFetch(url: string): Promise<Response> {
  const handler = mocks.protocolHandlers.get("uwork-preview");
  if (handler === undefined) throw new Error("未注册 uwork-preview 处理器");
  return (await handler({ url })) as Response;
}

const OWNER = { owner_type: "draft", owner_id: "draft-1" };

/** notifyChanged 广播用的稳定主窗口（不随 createdWindows 变化）。 */
let changedSent: number = 0;
const fakeWin = {
  isDestroyed: () => false,
  webContents: {
    send: (channel: string, payload: unknown) => {
      changedSent += 1;
      mocks.webSend(channel, payload);
    },
  },
};

async function setDraftOwner(): Promise<void> {
  await invoke("attachments:setOwner", OWNER);
}

/** nonce 载荷内核调用计数（grant 签发/消费/resolve 总和），用于断言未新增授权。 */
function nonceCallCount(): number {
  return kernelCalls().filter(([, , body]) => "nonce" in body).length;
}

beforeEach(async () => {
  changedSent = 0;
  routes = [];
  mocks.handlers.clear();
  mocks.request.mockReset();
  mocks.request.mockImplementation(async (url: string, init?: RequestInit) => {
    const method = String(init?.method ?? "GET");
    const raw = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    for (const route of routes) {
      const hit = route(url, method, raw);
      if (hit !== undefined) return hit;
    }
    throw new Error(`未桩内核请求 ${method} ${url}`);
  });
  mocks.webSend.mockReset();
  mocks.createdWindows.length = 0;
  mocks.windowCtorArgs.length = 0;
  mocks.showOpenDialog.mockReset();
  mocks.showSaveDialog.mockReset();
  mocks.copyFile.mockReset().mockResolvedValue(undefined);
  mocks.openPath.mockReset().mockResolvedValue("");
  mocks.showItemInFolder.mockReset();
  mocks.writeText.mockReset();
  mocks.spawn.mockReset().mockReturnValue({ on: vi.fn(), unref: vi.fn() });
  mocks.openExternal.mockReset().mockResolvedValue(undefined);
  mocks.getPathForFile.mockReset();
  mocks.realpath.mockReset().mockImplementation(async (p: string) => p);
  mocks.lstat.mockReset().mockImplementation(async () => ({
    isDirectory: () => false,
    isSymbolicLink: () => false,
  }));
  mocks.createReadStream.mockReset().mockImplementation(() => Readable.from([Buffer.from("file-body")]));
  mocks.readFile.mockReset().mockResolvedValue("file-body");
  mocks.dnsLookup.mockReset();
  mocks.httpsRequest.mockReset();
  mocks.execFile.mockReset().mockImplementation(
    (_file: string, _args: readonly string[], cb: (err: Error | null, stdout: string) => void) => {
      cb(null, '"IOPlatformUUID" = "TEST-DEVICE-UUID-0001"');
    },
  );
  registerAttachmentIpc(() => fakeWin as never);
  registerPreviewStream();
  // 模块态 owner/预览会话跨用例复位（clear 不触内核）
  await invoke("attachments:clearOwner");
});

describe("附件安全投影（计划 Task 9 Step 1 红测形状）", () => {
  it("renderer only receives attachment id and safe metadata", async () => {
    mocks.request.mockResolvedValue(
      response(200, {
        attachments: [
          {
            attachment_id: "att-1",
            name: "brief.md",
            size: 12,
            mime: "text/markdown",
            status: "ready",
            real_path: "/tmp/brief-raw.md",
            file_identity: "sha256:deadbeef",
            device_id: "device-9",
            nonce: "nonce-never-leaks",
          },
        ],
      }),
    );

    // 注册已在 beforeEach 完成（含广播窗口 getter）——此处不重复注册覆盖 getter
    await invoke("attachments:setOwner", OWNER);
    const result = await invoke("attachments:list");
    const rows = result.body.attachments as Record<string, unknown>[];

    expect(rows[0]).toEqual({
      attachment_id: "att-1",
      name: "brief.md",
      size: 12,
      mime: "text/markdown",
      status: "ready",
    });
    expect(JSON.stringify(result)).not.toContain("/tmp/");
    expect(JSON.stringify(result)).not.toContain("real_path");
    expect(JSON.stringify(result)).not.toContain("nonce");
  });

  it("内核行携带 owner 时投影保留 owner 安全字段", async () => {
    kernelRoute((url, method) => {
      if (method === "GET" && url === "/v1/chat/owners/draft/draft-1/attachments") {
        return response(200, {
          attachments: [
            {
              attachment_id: "att-2",
              name: "a.txt",
              size: 1,
              mime: "text/plain",
              status: "ready",
              owner_type: "draft",
              owner_id: "draft-1",
              real_path: "/tmp/a.txt",
            },
          ],
        });
      }
      return undefined;
    });
    await setDraftOwner();
    const result = await invoke("attachments:list");
    const ownedRows = result.body.attachments as Record<string, unknown>[];
    expect(ownedRows[0]).toMatchObject({
      attachment_id: "att-2",
      owner: { owner_type: "draft", owner_id: "draft-1" },
    });
    expect(JSON.stringify(result)).not.toContain("/tmp/a.txt");
  });

  it("未设置 owner 时 list/addPaths 返回 409 且不调用内核", async () => {
    const listed = await invoke("attachments:list");
    expect(listed.status).toBe(409);
    const added = await invoke("attachments:addPaths", ["/tmp/x.txt"]);
    expect(added.status).toBe(409);
    expect(mocks.request).not.toHaveBeenCalled();
  });
});

describe("选择与限定区 drop/paste", () => {
  it("pick 多选经 realpath+lstat 归一后登记；目录返回 directory_detected 引导绑定空间", async () => {
    mocks.showOpenDialog.mockResolvedValue({
      canceled: false,
      filePaths: ["/tmp/brief.md", "/tmp/folder-a", ""],
    });
    mocks.lstat.mockImplementation(async (p: string) => ({
      isDirectory: () => p === "/tmp/folder-a",
      isSymbolicLink: () => false,
    }));
    kernelRoute((url, method) => {
      if (method === "POST" && url === "/v1/chat/attachments") {
        return response(200, {
          attachment: {
            attachment_id: "att-pick",
            name: "brief.md",
            size: 12,
            mime: "text/markdown",
            status: "selected",
            owner_type: "draft",
            owner_id: "draft-1",
          },
        });
      }
      return undefined;
    });
    await setDraftOwner();

    const result = await invoke("attachments:pick");

    expect(result.body.canceled).toBe(false);
    expect(result.body.attachments).toEqual([
      {
        attachment_id: "att-pick",
        name: "brief.md",
        size: 12,
        mime: "text/markdown",
        status: "selected",
        owner: { owner_type: "draft", owner_id: "draft-1" },
      },
    ]);
    expect(result.body.directories).toEqual(["folder-a"]);
    const registers = kernelCalls().filter(([url, method]) => url === "/v1/chat/attachments" && method === "POST");
    expect(registers).toHaveLength(1);
    // 内核 RegisterRequest 契约（Task 7/T20 归一）：path+device_id，无 real_path
    expect(registers[0][2]).toEqual({
      owner_type: "draft",
      owner_id: "draft-1",
      path: "/tmp/brief.md",
      device_id: STABLE_DEVICE_ID,
    });
    expect(JSON.stringify(result)).not.toContain("/tmp/");
    // 空路径与目录均不登记
  });

  it("限定区 drop 走 addPaths：preventDefault＋路径数组＋owner，路径策略判定留在 main", async () => {
    mocks.getPathForFile.mockReturnValue("/tmp/dropped-a.txt");
    kernelRoute((url, method) => {
      if (method === "POST" && url === "/v1/chat/attachments") {
        return response(200, {
          attachment: {
            attachment_id: "att-drop",
            name: "dropped-a.txt",
            size: 3,
            mime: "text/plain",
            status: "validating",
            owner_type: "draft",
            owner_id: "draft-1",
          },
        });
      }
      return undefined;
    });
    await setDraftOwner();

    const zone = document.createElement("div");
    zone.setAttribute("data-chat-composer", "");
    document.body.appendChild(zone);
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { files: [{ name: "dropped-a.txt" }] } });
    zone.dispatchEvent(event);

    await Promise.resolve();
    await Promise.resolve();
    // 等整条投喂链（登记→安全投影→changed 广播）结束：内核请求 mock 在调用瞬间即记录，
    // 不能只等登记出现——changed 广播在响应处理之后
    await vi.waitFor(() => {
      expect(changedSent).toBe(1);
    });
    expect(event.defaultPrevented).toBe(true);
    expect(mocks.getPathForFile).toHaveBeenCalledWith({ name: "dropped-a.txt" });
    expect(kernelCalls().find(([url]) => url === "/v1/chat/attachments")?.[2]).toEqual({
      owner_type: "draft",
      owner_id: "draft-1",
      path: "/tmp/dropped-a.txt",
      device_id: STABLE_DEVICE_ID,
    });
    expect(mocks.webSend).toHaveBeenCalledWith("attachments:changed", expect.anything());
    zone.remove();
  });

  it("限定区外：文件拖拽 drop/dragover 一律 preventDefault（杜绝整窗导航）但不解析路径不调用内核；非文件拖拽与 paste 不拦截", async () => {
    await setDraftOwner();
    const outside = document.createElement("div");
    document.body.appendChild(outside);

    // 真实 Chromium 文件拖拽：dataTransfer.types 恒含 "Files"（审核修复轮 D1：区外按 types 判定）
    const fileDragover = new Event("dragover", { bubbles: true, cancelable: true });
    Object.defineProperty(fileDragover, "dataTransfer", { value: { types: ["Files"], files: [{ name: "x.txt" }] } });
    outside.dispatchEvent(fileDragover);
    const fileDrop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(fileDrop, "dataTransfer", { value: { types: ["Files"], files: [{ name: "x.txt" }] } });
    outside.dispatchEvent(fileDrop);
    // 非文件拖拽：区外不动
    const plainDrop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(plainDrop, "dataTransfer", { value: { types: ["text/plain"], files: [] } });
    outside.dispatchEvent(plainDrop);
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: { files: [{ name: "x.txt" }] } });
    outside.dispatchEvent(paste);

    expect(fileDragover.defaultPrevented).toBe(true);
    expect(fileDrop.defaultPrevented).toBe(true);
    expect(plainDrop.defaultPrevented).toBe(false);
    expect(paste.defaultPrevented).toBe(false);
    expect(mocks.getPathForFile).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
    outside.remove();
  });

  it("限定区内文本 paste 不拦截；文件 paste 拦截并登记", async () => {
    kernelRoute((_url, method) =>
      method === "POST"
        ? response(200, {
            attachment: {
              attachment_id: "att-paste",
              name: "pasted.txt",
              size: 2,
              mime: "text/plain",
              status: "validating",
              owner_type: "draft",
              owner_id: "draft-1",
            },
          })
        : undefined,
    );
    await setDraftOwner();

    const zone = document.createElement("div");
    zone.setAttribute("data-chat-dropzone", "");
    document.body.appendChild(zone);

    const textPaste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(textPaste, "clipboardData", { value: { files: [] } });
    zone.dispatchEvent(textPaste);
    expect(textPaste.defaultPrevented).toBe(false);
    expect(mocks.request).not.toHaveBeenCalled();

    mocks.getPathForFile.mockReturnValue("/tmp/pasted.txt");
    const filePaste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(filePaste, "clipboardData", { value: { files: [{ name: "pasted.txt" }] } });
    zone.dispatchEvent(filePaste);
    await vi.waitFor(() => {
      expect(changedSent).toBe(1);
    });
    expect(filePaste.defaultPrevented).toBe(true);
    zone.remove();
  });

  it("空路径与 realpath 失败拒绝，不登记", async () => {
    mocks.realpath.mockRejectedValue(new Error("ENOENT"));
    await setDraftOwner();
    const empty = await invoke("attachments:addPaths", ["", "   "]);
    expect(empty.status).toBe(422);
    expect(mocks.request).not.toHaveBeenCalled();
    const missing = await invoke("attachments:addPaths", ["/tmp/ghost.txt"]);
    expect(missing.status).toBe(422);
    expect(mocks.request).not.toHaveBeenCalled();
  });
});

describe("登记契约归一（Task 20 移交修复：前端载荷=内核 RegisterRequest 契约）", () => {
  function stubRegister(): void {
    kernelRoute((url, method) => {
      if (method === "POST" && url === "/v1/chat/attachments") {
        return response(200, {
          attachment: {
            attachment_id: "att-contract",
            name: "contract.txt",
            size: 2,
            mime: "text/plain",
            status: "validating",
            owner_type: "draft",
            owner_id: "draft-1",
          },
        });
      }
      return undefined;
    });
  }

  it("登记载荷含 path+device_id 且不含 real_path（对真内核不再 422）", async () => {
    stubRegister();
    await setDraftOwner();
    const result = await invoke("attachments:addPaths", ["/tmp/contract.txt"]);
    expect(result.status).toBe(200);
    const register = kernelCalls().find(([url, method]) => url === "/v1/chat/attachments" && method === "POST");
    expect(register).toBeDefined();
    const payload = register?.[2] as Record<string, unknown>;
    expect(payload.path).toBe("/tmp/contract.txt");
    expect(typeof payload.device_id).toBe("string");
    expect((payload.device_id as string).length).toBeGreaterThan(0);
    expect(JSON.stringify(payload)).not.toContain("real_path");
  });

  it("device_id 为稳定设备标识（IOPlatformUUID 级）且进程内缓存只解析一次", async () => {
    stubRegister();
    await setDraftOwner();
    const resolvedBefore = mocks.execFile.mock.calls.length;
    await invoke("attachments:addPaths", ["/tmp/c1.txt"]);
    const firstPost = kernelCalls().find(([url, method]) => url === "/v1/chat/attachments" && method === "POST");
    const firstDeviceId = (firstPost?.[2] as Record<string, unknown>).device_id;
    // 值即 execFile 桩返回的稳定标识（非 hostname 兜底）＝走了稳定标识源
    expect(firstDeviceId).toBe(STABLE_DEVICE_ID);
    await invoke("attachments:addPaths", ["/tmp/c2.txt"]);
    const secondDeviceId = (
      kernelCalls().filter(([url, method]) => url === "/v1/chat/attachments" && method === "POST").pop()?.[2] as Record<string, unknown>
    ).device_id;
    expect(secondDeviceId).toBe(firstDeviceId); // 同进程内值稳定
    // 缓存语义：两次登记至多新增一次设备标识解析（模块级缓存可能已被更早用例预热）
    expect(mocks.execFile.mock.calls.length).toBeLessThanOrEqual(resolvedBefore + 1);
  });

  it("内核竞态目录（200+directory_detected）按目录引导，不再误报 502", async () => {
    kernelRoute((url, method) => {
      if (method === "POST" && url === "/v1/chat/attachments") {
        return response(200, {
          attachment: null,
          directory_detected: true,
          real_path: "/tmp/race-folder",
          deduplicated: false,
        });
      }
      return undefined;
    });
    await setDraftOwner();
    const result = await invoke("attachments:addPaths", ["/tmp/race-folder"]);
    expect(result.status).toBe(200);
    expect(result.body.directories).toEqual(["race-folder"]);
    expect(result.body.attachments).toEqual([]);
  });
});

describe("owner 生命周期", () => {
  it("setOwner 切换先 clear 再设：新 owner 即刻生效，旧 owner 不残留", async () => {
    kernelRoute((url, method, body) => {
      if (method === "POST" && url === "/v1/chat/attachments") {
        return response(200, {
          attachment: {
            attachment_id: "att-owner",
            name: "o.txt",
            size: 1,
            mime: "text/plain",
            status: "ready",
            owner_type: body.owner_type as string,
            owner_id: body.owner_id as string,
          },
        });
      }
      return undefined;
    });
    await invoke("attachments:setOwner", { owner_type: "draft", owner_id: "draft-A" });
    await invoke("attachments:addPaths", ["/tmp/a.txt"]);
    // 会话切换：不经 clearOwner 直接 setOwner——main 内部先 clear 再设
    await invoke("attachments:setOwner", { owner_type: "session", owner_id: "sess-B" });
    await invoke("attachments:addPaths", ["/tmp/b.txt"]);
    await invoke("attachments:clearOwner");

    const owners = kernelCalls()
      .filter(([url]) => url === "/v1/chat/attachments")
      .map(([, , body]) => `${body.owner_type}:${body.owner_id}`);
    expect(owners).toEqual(["draft:draft-A", "session:sess-B"]);

    const afterClear = await invoke("attachments:addPaths", ["/tmp/c.txt"]);
    expect(afterClear.status).toBe(409);
    expect(kernelCalls().filter(([url]) => url === "/v1/chat/attachments")).toHaveLength(2);
  });

  it("clearOwner 撤销在途预览会话：协议面随 owner 清理拒绝旧 session", async () => {
    kernelRoute((url, method) => {
      if (method === "POST" && url.endsWith("/validate")) {
        return response(200, {
          attachment: {
            attachment_id: "att-3",
            name: "pic.png",
            size: 9,
            mime: "image/png",
            status: "ready",
          },
        });
      }
      if (method === "POST" && url.endsWith("/grants")) return response(200, { grant_id: "g-1" });
      if (method === "POST" && url.endsWith("/grants/consume")) return response(200, { ok: true });
      if (method === "POST" && url.endsWith("/preview/resolve")) {
        return response(200, { real_path: "/tmp/att-file.png", mime: "image/png" });
      }
      return undefined;
    });
    await setDraftOwner();
    const opened = await invoke("attachments:preview", "att-3");
    expect(opened.body.ok).toBe(true);
    const url = String(opened.body.preview_url);
    expect((await previewFetch(url)).status).toBe(200);

    await invoke("attachments:clearOwner");
    const denied = await previewFetch(url);
    expect(denied.status).toBe(403);
  });
});

describe("grant 与预览", () => {
  it("uwork-preview 在 app ready 前注册为 privileged scheme", () => {
    const before = mocks.privilegedSchemes.length;
    registerPreviewScheme();
    registerPreviewScheme();
    expect(mocks.privilegedSchemes).toHaveLength(before + 1);
    expect(mocks.privilegedSchemes.at(-1)).toEqual({
      scheme: "uwork-preview",
      privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
    });
  });

  it("denied 附件预览硬拒绝：403 且不签发 grant", async () => {
    kernelRoute((url, method) => {
      if (method === "POST" && url.endsWith("/validate")) {
        return response(200, {
          attachment: {
            attachment_id: "att-deny",
            name: "secret.pem",
            size: 4,
            mime: "text/plain",
            status: "denied",
          },
        });
      }
      return undefined;
    });
    await setDraftOwner();

    const result = await invoke("attachments:preview", "att-deny");

    expect(result.status).toBe(403);
    expect(result.body.detail).toMatchObject({ code: "ATTACHMENT_DENIED" });
    expect(kernelCalls().filter(([, , body]) => "nonce" in body)).toHaveLength(0);
  });

  it("上传即同意：预览直接 issue+consume 取流；nonce 不出 main", async () => {
    const issuedNonces: string[] = [];
    kernelRoute((url, method, body) => {
      if (method === "POST" && url.endsWith("/validate")) {
        return response(200, {
          attachment: { attachment_id: "att-5", name: "doc.md", size: 5, mime: "text/markdown", status: "ready" },
        });
      }
      if (method === "POST" && url.endsWith("/grants")) {
        expect(typeof body.nonce).toBe("string");
        expect((body.nonce as string).length).toBeGreaterThan(20);
        issuedNonces.push(body.nonce as string);
        expect(typeof body.preview_session_id).toBe("string");
        return response(200, { grant_id: "g-2" });
      }
      if (method === "POST" && url.endsWith("/grants/consume")) {
        expect(body.grant_id).toBe("g-2");
        expect(body.nonce).toBe(issuedNonces[0]);
        return response(200, { ok: true });
      }
      if (method === "POST" && url.endsWith("/preview/resolve")) {
        return response(200, { real_path: "/tmp/att-file.md", mime: "text/markdown" });
      }
      return undefined;
    });
    await setDraftOwner();

    const confirmed = await invoke("attachments:preview", "att-5");

    expect(confirmed.body.ok).toBe(true);
    expect(confirmed.body.requires_confirm).toBeUndefined();
    expect(confirmed.body.preview_kind).toBe("markdown");
    const url = String(confirmed.body.preview_url);
    expect(url.startsWith("uwork-preview://attachment/att-5?session=")).toBe(true);
    expect(JSON.stringify(confirmed)).not.toContain("nonce");
    expect(JSON.stringify(confirmed)).not.toContain("/tmp/");

    const fetched = await previewFetch(url);
    expect(fetched.status).toBe(200);
    expect(fetched.headers.get("content-type")).toBe("text/markdown");
    expect(fetched.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await fetched.text()).toBe("file-body");
  });

  it("markdown 原件按原字节返回（主进程不预渲染 HTML，消毒与渲染在渲染层）", async () => {
    kernelRoute((url, method) => {
      if (method === "POST" && url.endsWith("/validate")) {
        return response(200, {
          attachment: { attachment_id: "att-md", name: "brief.md", size: 30, mime: "text/markdown", status: "ready" },
        });
      }
      if (method === "POST" && url.endsWith("/grants")) return response(200, { grant_id: "g-md" });
      if (method === "POST" && url.endsWith("/grants/consume")) return response(200, { ok: true });
      if (method === "POST" && url.endsWith("/preview/resolve")) {
        return response(200, { real_path: "/tmp/brief.md", mime: "text/markdown" });
      }
      return undefined;
    });
    const markdown = "# 一级标题\n\n<script>alert(1)</script>\n\n- 列表项\n";
    mocks.createReadStream.mockImplementation(() => Readable.from([Buffer.from(markdown)]));
    await setDraftOwner();

    const opened = await invoke("attachments:preview", "att-md");
    expect(opened.body.preview_url).toBeDefined();
    const fetched = await previewFetch(String(opened.body.preview_url));

    expect(fetched.status).toBe(200);
    expect(fetched.headers.get("content-type")).toBe("text/markdown");
    expect(fetched.headers.get("cache-control")).toBe("no-store");
    expect(fetched.headers.get("x-content-type-options")).toBe("nosniff");
    expect(fetched.headers.get("content-security-policy")).toBeNull();
    const body = await fetched.text();
    expect(body).toBe(markdown);
    expect(body).not.toContain("<html");
  });

  it("text/* 原件按原字节返回（主进程不生成预览 HTML）", async () => {
    kernelRoute((url, method) => {
      if (method === "POST" && url.endsWith("/validate")) {
        return response(200, {
          attachment: { attachment_id: "att-txt", name: "notes.txt", size: 12, mime: "text/plain", status: "ready" },
        });
      }
      if (method === "POST" && url.endsWith("/grants")) return response(200, { grant_id: "g-txt" });
      if (method === "POST" && url.endsWith("/grants/consume")) return response(200, { ok: true });
      if (method === "POST" && url.endsWith("/preview/resolve")) {
        return response(200, { real_path: "/tmp/notes.txt", mime: "text/plain" });
      }
      return undefined;
    });
    const source = 'if (a < b) { console.log("<script>"); }';
    mocks.createReadStream.mockImplementation(() => Readable.from([Buffer.from(source)]));
    await setDraftOwner();

    const opened = await invoke("attachments:preview", "att-txt");
    const fetched = await previewFetch(String(opened.body.preview_url));

    expect(fetched.status).toBe(200);
    expect(fetched.headers.get("content-type")).toBe("text/plain");
    expect(fetched.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await fetched.text()).toBe(source);
  });

  it("内核 resolve 视图以 real_path 为真源：完整视图返回 200 且非 denied", async () => {
    kernelRoute((url, method) => {
      if (method === "POST" && url.endsWith("/validate")) {
        return response(200, {
          attachment: { attachment_id: "att-view", name: "pic.png", size: 9, mime: "image/png", status: "ready" },
        });
      }
      if (method === "POST" && url.endsWith("/grants")) return response(200, { grant_id: "g-view" });
      if (method === "POST" && url.endsWith("/grants/consume")) return response(200, { ok: true });
      if (method === "POST" && url.endsWith("/preview/resolve")) {
        // 内核 _resolve_view 全键（attachment_service.preview_resolve 原样返回）
        return response(200, {
          attachment_id: "att-view",
          real_path: "/tmp/att-view.png",
          mime: "image/png",
          preview_kind: "image",
          preview_session_id: "sess-from-kernel",
        });
      }
      return undefined;
    });
    await setDraftOwner();

    const opened = await invoke("attachments:preview", "att-view");
    const served = await previewFetch(String(opened.body.preview_url));

    expect(served.status).toBe(200);
    const servedBody = await served.text();
    expect(servedBody).toBe("file-body");
    expect(servedBody).not.toContain("denied");
  });

  it("内核 resolve 视图缺 real_path 时预览拒绝为 403 denied（不回落旧 path 键）", async () => {
    kernelRoute((url, method) => {
      if (method === "POST" && url.endsWith("/validate")) {
        return response(200, {
          attachment: { attachment_id: "att-nokey", name: "legacy.md", size: 5, mime: "text/markdown", status: "ready" },
        });
      }
      if (method === "POST" && url.endsWith("/grants")) return response(200, { grant_id: "g-nokey" });
      if (method === "POST" && url.endsWith("/grants/consume")) return response(200, { ok: true });
      if (method === "POST" && url.endsWith("/preview/resolve")) {
        // 旧假键 path 不再被消费：缺 real_path 一律拒绝，防任意文件读取回落
        return response(200, { path: "/tmp/legacy.md", mime: "text/markdown" });
      }
      return undefined;
    });
    await setDraftOwner();

    const opened = await invoke("attachments:preview", "att-nokey");
    const served = await previewFetch(String(opened.body.preview_url));

    expect(served.status).toBe(403);
    expect(await served.text()).toBe("denied");
  });

  it("grant 重放（nonce 复用）在 consume 阶段拒绝并透出错误码", async () => {
    kernelRoute((url, method) => {
      if (method === "POST" && url.endsWith("/validate")) {
        return response(200, {
          attachment: { attachment_id: "att-6", name: "r.md", size: 1, mime: "text/markdown", status: "ready" },
        });
      }
      if (method === "POST" && url.endsWith("/grants")) return response(200, { grant_id: "g-3" });
      if (method === "POST" && url.endsWith("/grants/consume")) {
        return response(409, { detail: { code: "ATTACHMENT_GRANT_REPLAY", message: "重放" } });
      }
      return undefined;
    });
    await setDraftOwner();

    const result = await invoke("attachments:preview", "att-6");
    expect(result.body.ok).toBe(false);
    expect(result.body.code).toBe("ATTACHMENT_GRANT_REPLAY");
  });

  it("resolve 拒绝（grant 过期/文件替换）时协议面返回 403 且不泄露路径", async () => {
    kernelRoute((url, method) => {
      if (method === "POST" && url.endsWith("/validate")) {
        return response(200, {
          attachment: { attachment_id: "att-7", name: "s.md", size: 1, mime: "text/markdown", status: "ready" },
        });
      }
      if (method === "POST" && url.endsWith("/grants")) return response(200, { grant_id: "g-4" });
      if (method === "POST" && url.endsWith("/grants/consume")) return response(200, { ok: true });
      if (method === "POST" && url.endsWith("/preview/resolve")) {
        return response(409, { detail: { code: "ATTACHMENT_STALE", message: "文件身份变化" } });
      }
      return undefined;
    });
    await setDraftOwner();
    const opened = await invoke("attachments:preview", "att-7");
    const fetched = await previewFetch(String(opened.body.preview_url));
    expect(fetched.status).toBe(403);
    expect(await fetched.text()).not.toContain("/tmp/");
  });

  it("resolve 跨账号（403/404）时协议面拒绝且不泄露 main 专用路径", async () => {
    let resolveStatus = 403;
    kernelRoute((url, method) => {
      if (method === "POST" && url.endsWith("/validate")) {
        return response(200, {
          attachment: { attachment_id: "att-12", name: "x.md", size: 1, mime: "text/markdown", status: "ready" },
        });
      }
      if (method === "POST" && url.endsWith("/grants")) return response(200, { grant_id: "g-12" });
      if (method === "POST" && url.endsWith("/grants/consume")) return response(200, { ok: true });
      if (method === "POST" && url.endsWith("/preview/resolve")) {
        // 错误体刻意携带 path，验证协议面拒绝分支不透传任何正文
        return response(resolveStatus, { detail: { code: "ACCOUNT_MISMATCH" }, path: "/tmp/cross-secret.md" });
      }
      return undefined;
    });
    await setDraftOwner();
    const opened = await invoke("attachments:preview", "att-12");
    const url = String(opened.body.preview_url);

    const forbidden = await previewFetch(url);
    expect(forbidden.status).toBe(404); // 非 409 的内核拒绝统一映射 404
    expect(await forbidden.text()).not.toContain("/tmp/cross-secret.md");

    resolveStatus = 404;
    const missing = await previewFetch(url);
    expect(missing.status).toBe(404);
    expect(await missing.text()).not.toContain("/tmp/cross-secret.md");
  });

  it("HTML 附件返回 preview_url 与原件字节（消毒在渲染层完成，不创建独立窗）", async () => {
    kernelRoute((url, method) => {
      if (method === "POST" && url.endsWith("/validate")) {
        return response(200, {
          attachment: { attachment_id: "att-8", name: "page.html", size: 30, mime: "text/html", status: "ready" },
        });
      }
      if (method === "POST" && url.endsWith("/grants")) return response(200, { grant_id: "g-5" });
      if (method === "POST" && url.endsWith("/grants/consume")) return response(200, { ok: true });
      if (method === "POST" && url.endsWith("/preview/resolve")) {
        return response(200, { real_path: "/tmp/page.html", mime: "text/html" });
      }
      return undefined;
    });
    await setDraftOwner();

    const result = await invoke("attachments:preview", "att-8");

    expect(result.body.ok).toBe(true);
    expect(result.body.preview_kind).toBe("html");
    expect(String(result.body.preview_url)).toMatch(/^uwork-preview:\/\/attachment\/att-8\?session=/);
    // HTML 独立沙箱窗已删除：一律在面板沙箱 iframe 内呈现
    expect(mocks.createdWindows).toHaveLength(0);
    const served = await previewFetch(String(result.body.preview_url));
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("text/html");
    expect(served.headers.get("x-content-type-options")).toBe("nosniff");
    expect(served.headers.get("cache-control")).toBe("no-store");
    expect(await served.text()).toBe("file-body");
  });

  it("内置预览关闭通道 closePreview：renderer 关闭即撤销授权面（幂等）", async () => {
    kernelRoute((url, method) => {
      if (method === "POST" && url.endsWith("/validate")) {
        return response(200, {
          attachment: { attachment_id: "att-10", name: "doc.md", size: 6, mime: "text/markdown", status: "ready" },
        });
      }
      if (method === "POST" && url.endsWith("/grants")) return response(200, { grant_id: "g-7" });
      if (method === "POST" && url.endsWith("/grants/consume")) return response(200, { ok: true });
      if (method === "POST" && url.endsWith("/preview/resolve")) {
        return response(200, { real_path: "/tmp/att-file.md", mime: "text/markdown" });
      }
      return undefined;
    });
    await setDraftOwner();
    const opened = await invoke("attachments:preview", "att-10");
    const url = String(opened.body.preview_url);
    expect((await previewFetch(url)).status).toBe(200);

    const closed = await invoke("attachments:closePreview", String(opened.body.preview_session_id));
    expect(closed.body.ok).toBe(true);
    expect((await previewFetch(url)).status).toBe(403);
    // 幂等：重复关闭与未知 sid 同样成功
    const again = await invoke("attachments:closePreview", String(opened.body.preview_session_id));
    expect(again.body.ok).toBe(true);
    const ghost = await invoke("attachments:closePreview", "never-opened");
    expect(ghost.body.ok).toBe(true);
  });

  it("任意已登记类型统一签发预览会话并返回原字节（渲染层按类型渲染或回落）", async () => {
    kernelRoute((url, method) => {
      if (method === "POST" && url.endsWith("/validate")) {
        return response(200, {
          attachment: {
            attachment_id: "att-11",
            name: "blob.bin",
            size: 6,
            mime: "application/octet-stream",
            status: "ready",
          },
        });
      }
      if (method === "POST" && url.endsWith("/grants")) return response(200, { grant_id: "g-11" });
      if (method === "POST" && url.endsWith("/grants/consume")) return response(200, { ok: true });
      if (method === "POST" && url.endsWith("/preview/resolve")) {
        return response(200, { real_path: "/tmp/blob.bin", mime: "application/octet-stream" });
      }
      return undefined;
    });
    await setDraftOwner();
    const result = await invoke("attachments:preview", "att-11");

    expect(result.status).toBe(200);
    expect(result.body.preview_kind).toBe("other");
    expect(String(result.body.preview_url)).toMatch(/^uwork-preview:\/\/attachment\/att-11\?session=/);
    const served = await previewFetch(String(result.body.preview_url));
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("application/octet-stream");
    expect(mocks.createdWindows).toHaveLength(0);
  });
});

describe("预览联网（preview_network）", () => {
  /** 建立一个已开启的图片预览会话，返回 preview_session_id 与联网授权前的 nonce 调用基线。 */
  async function openImagePreview(): Promise<{ sessionId: string; baseline: number }> {
    kernelRoute((url, method, body) => {
      if (method === "POST" && url.endsWith("/validate")) {
        return response(200, {
          attachment: { attachment_id: "att-net", name: "chart.html", size: 9, mime: "image/png", status: "ready" },
        });
      }
      if (method === "POST" && url.endsWith("/grants")) {
        if (body.target_url !== undefined && String(body.target_url).includes("denied.example")) {
          return response(403, { detail: { code: "ATTACHMENT_NETWORK_DENIED" } });
        }
        return response(200, { grant_id: "g-net" });
      }
      if (method === "POST" && url.endsWith("/grants/consume")) {
        if (body.target_url !== undefined && String(body.target_url).includes("mismatch.example")) {
          return response(409, { detail: { code: "ATTACHMENT_GRANT_TARGET_MISMATCH" } });
        }
        return response(200, { ok: true });
      }
      if (method === "POST" && url.endsWith("/preview/resolve")) {
        return response(200, { real_path: "/tmp/att-file.png", mime: "image/png" });
      }
      return undefined;
    });
    await setDraftOwner();
    const opened = await invoke("attachments:preview", "att-net");
    expect(opened.body.ok).toBe(true);
    return { sessionId: String(opened.body.preview_session_id), baseline: nonceCallCount() };
  }

  it("未知预览会话拒绝联网授权", async () => {
    const result = await invoke("attachments:grantPreviewNetwork", "ghost-session", "https://example.com/a.js");
    expect(result.status).toBe(403);
    expect(result.body.detail).toMatchObject({ code: "ATTACHMENT_NETWORK_DENIED" });
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it.each([
    ["javascript:alert(1)", "仅允许 http/https 目标"],
    ["file:///etc/passwd", "仅允许 http/https 目标"],
    ["http://127.0.0.1/secret", "目标命中 loopback/私网/link-local"],
    ["http://10.1.2.3/secret", "目标命中 loopback/私网/link-local"],
    ["http://169.254.169.254/latest/meta-data", "目标命中 loopback/私网/link-local"],
    ["http://[::1]/secret", "目标命中 loopback/私网/link-local"],
    // IPv4-mapped hex 形态（P1-1：::ffff:7f00:1 = 127.0.0.1、::ffff:a00:1 = 10.0.0.1、
    // ::FFFF:C0A8:101 = 192.168.1.1，大小写不敏感）
    ["http://[::ffff:7f00:1]/secret", "目标命中 loopback/私网/link-local"],
    ["http://[::ffff:a00:1]/secret", "目标命中 loopback/私网/link-local"],
    ["http://[::FFFF:C0A8:101]/secret", "目标命中 loopback/私网/link-local"],
    // IPv4-compatible（deprecated）hex 与点分形态（::7f00:1 / ::127.0.0.1 均内嵌 127.0.0.1）
    ["http://[::7f00:1]/secret", "目标命中 loopback/私网/link-local"],
    ["http://[::127.0.0.1]/secret", "目标命中 loopback/私网/link-local"],
    // IPv6 组播段（ff02::1 link-local 组播）
    ["http://[ff02::1]/secret", "目标命中 loopback/私网/link-local"],
    // IPv4 组播与受限广播段
    ["http://224.0.0.1/secret", "目标命中 loopback/私网/link-local"],
    ["http://255.255.255.255/secret", "目标命中 loopback/私网/link-local"],
    // 非法 IPv6 文本按拒绝处理（URL 解析层即拒绝）
    ["http://[zz::1]/secret", "URL 无法解析"],
  ])("URL 白名单/私网字面量拒绝：%s", async (url, reason) => {
    const { sessionId, baseline } = await openImagePreview();
    const result = await invoke("attachments:grantPreviewNetwork", sessionId, url);
    expect(result.status).toBe(403);
    // 断言具体拒绝原因来自 URL 校验，而非会话失效
    expect(result.body.detail).toMatchObject({ code: "ATTACHMENT_NETWORK_DENIED", message: reason });
    expect(nonceCallCount()).toBe(baseline);
    expect(mocks.dnsLookup).not.toHaveBeenCalled();
  });

  it("IPv4-mapped 公网地址（::ffff:abcd:ef01 = 171.205.239.1）按映射规则放行并固定连接", async () => {
    let pinnedLookupAddress: string | null = null;
    mocks.httpsRequest.mockImplementation((...args: unknown[]) => {
      const [url, options, cb] = args as [
        URL,
        Record<string, unknown>,
        (res: unknown) => void,
      ];
      const lookup = options.lookup as (
        host: string,
        opts: unknown,
        callback: (err: NodeJS.ErrnoException | null, address: string, family: number) => void,
      ) => void;
      lookup(url.hostname, {}, (err, address) => {
        pinnedLookupAddress = err ? null : address;
      });
      const req = new EventEmitter() as EventEmitter & { end: () => void; destroy: () => void };
      req.end = () => {
        queueMicrotask(() => {
          const res = new EventEmitter() as EventEmitter & {
            statusCode: number;
            headers: Record<string, string>;
            setEncoding: () => void;
            resume: () => void;
          };
          res.statusCode = 200;
          res.headers = { "content-type": "text/plain" };
          res.setEncoding = () => undefined;
          res.resume = () => undefined;
          cb(res);
          queueMicrotask(() => {
            res.emit("data", Buffer.from("mapped-ok"));
            res.emit("end");
          });
        });
      };
      req.destroy = () => undefined;
      return req;
    });
    const { sessionId } = await openImagePreview();
    const result = await invoke(
      "attachments:grantPreviewNetwork",
      sessionId,
      "http://[::FFFF:ABCD:EF01]/resource.txt",
    );
    // 公网映射地址不被误拒：授权签发并完成受限抓取，连接固定到解析后的地址
    expect(result.status).toBe(200);
    expect(result.body.ok).toBe(true);
    expect(kernelCalls().some(([, , body]) => body.operation === "preview_network")).toBe(true);
    expect(mocks.dnsLookup).not.toHaveBeenCalled();
    expect(pinnedLookupAddress).toBe("::ffff:abcd:ef01");
  });

  it("DNS 解析为私网地址时拒绝（URL 替换防护：签发前先校验）", async () => {
    mocks.dnsLookup.mockResolvedValue([{ address: "192.168.0.9", family: 4 }]);
    const { sessionId, baseline } = await openImagePreview();
    const result = await invoke("attachments:grantPreviewNetwork", sessionId, "https://public.example.com/a.js");
    expect(result.status).toBe(403);
    expect(result.body.detail).toMatchObject({
      code: "ATTACHMENT_NETWORK_DENIED",
      message: "目标命中 loopback/私网/link-local",
    });
    expect(nonceCallCount()).toBe(baseline);
  });

  it("合法公网 URL：issue+consume 绑定规范化 target_url，单次抓取经 uwork-preview 通道返回，正文不直连 renderer", async () => {
    mocks.dnsLookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
    let pinnedLookupAddress: string | null = null;
    mocks.httpsRequest.mockImplementation((...args: unknown[]) => {
      const [url, options, cb] = args as [
        URL,
        Record<string, unknown>,
        (res: unknown) => void,
      ];
      const lookup = options.lookup as (
        host: string,
        opts: unknown,
        callback: (err: NodeJS.ErrnoException | null, address: string, family: number) => void,
      ) => void;
      lookup(url.hostname, {}, (err, address) => {
        pinnedLookupAddress = err ? null : address;
      });
      const req = new EventEmitter() as EventEmitter & { end: () => void; destroy: () => void };
      req.end = () => {
        queueMicrotask(() => {
          const res = new EventEmitter() as EventEmitter & {
            statusCode: number;
            headers: Record<string, string>;
            setEncoding: () => void;
            resume: () => void;
          };
          res.statusCode = 200;
          res.headers = { "content-type": "application/javascript" };
          res.setEncoding = () => undefined;
          res.resume = () => undefined;
          cb(res);
          queueMicrotask(() => {
            res.emit("data", Buffer.from("SECRET_RESOURCE_BODY"));
            res.emit("end");
          });
        });
      };
      req.destroy = () => undefined;
      return req;
    });
    const { sessionId } = await openImagePreview();
    const result = await invoke(
      "attachments:grantPreviewNetwork",
      sessionId,
      "https://public.example.com/a.js?v=1#frag",
    );

    expect(result.status).toBe(200);
    expect(result.body.ok).toBe(true);
    const networkGrant = kernelCalls().find(
      ([, , body]) => body.operation === "preview_network",
    );
    expect(networkGrant?.[0]).toBe("/v1/chat/attachments/att-net/grants");
    expect(networkGrant?.[2]).toMatchObject({
      operation: "preview_network",
      target_url: "https://public.example.com/a.js?v=1",
    });
    expect(typeof networkGrant?.[2].nonce).toBe("string");
    expect(pinnedLookupAddress).toBe("93.184.216.34");
    expect(JSON.stringify(result)).not.toContain("SECRET_RESOURCE_BODY");
    // 正文经协议面受限返回
    const proxyUrl = String(result.body.proxy_url);
    const served = await previewFetch(proxyUrl);
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("application/javascript");
    expect(await served.text()).toBe("SECRET_RESOURCE_BODY");
    expect(proxyUrl).toBe(`uwork-preview://attachment/att-net?session=${sessionId}&net=${proxyUrl.split("&net=")[1]}`);
  });

  it("目标 URL 与签发不一致（替换）在 consume 阶段拒绝", async () => {
    mocks.dnsLookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
    const { sessionId } = await openImagePreview();
    const result = await invoke(
      "attachments:grantPreviewNetwork",
      sessionId,
      "https://mismatch.example.com/other.js",
    );
    expect(result.body.ok).toBe(false);
    expect(result.body.code).toBe("ATTACHMENT_GRANT_TARGET_MISMATCH");
  });

  it("内核侧判网络拒绝（ATTACHMENT_NETWORK_DENIED）透出给调用方", async () => {
    mocks.dnsLookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
    const { sessionId } = await openImagePreview();
    const result = await invoke(
      "attachments:grantPreviewNetwork",
      sessionId,
      "https://denied.example.com/x.js",
    );
    expect(result.body.ok).toBe(false);
    expect(result.body.code).toBe("ATTACHMENT_NETWORK_DENIED");
  });

  it("重定向逐跳重验：302 到 loopback 立即拒绝", async () => {
    mocks.dnsLookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
    mocks.httpsRequest.mockImplementation((...args: unknown[]) => {
      const cb = args[2] as (res: unknown) => void;
      const req = new EventEmitter() as EventEmitter & { end: () => void; destroy: () => void };
      req.end = () => {
        queueMicrotask(() => {
          const res = new EventEmitter() as EventEmitter & {
            statusCode: number;
            headers: Record<string, string>;
            setEncoding: () => void;
            resume: () => void;
          };
          res.statusCode = 302;
          res.headers = { location: "http://127.0.0.1/secret" };
          res.setEncoding = () => undefined;
          res.resume = () => undefined;
          cb(res);
          queueMicrotask(() => res.emit("end"));
        });
      };
      req.destroy = () => undefined;
      return req;
    });
    const { sessionId } = await openImagePreview();
    const result = await invoke("attachments:grantPreviewNetwork", sessionId, "https://public.example.com/r.js");
    expect(result.status).toBe(502);
    expect(result.body.detail).toMatchObject({ code: "ATTACHMENT_NETWORK_DENIED" });
    expect(mocks.httpsRequest).toHaveBeenCalledTimes(1);
  });

  it("单次抓取超 1 MiB 上限即 destroy 截断，不缓存超限正文", async () => {
    mocks.dnsLookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
    const destroyed: boolean[] = [];
    mocks.httpsRequest.mockImplementation((...args: unknown[]) => {
      const cb = args[2] as (res: unknown) => void;
      const req = new EventEmitter() as EventEmitter & { end: () => void; destroy: () => void };
      req.end = () => {
        queueMicrotask(() => {
          const res = new EventEmitter() as EventEmitter & {
            statusCode: number;
            headers: Record<string, string>;
            setEncoding: () => void;
            resume: () => void;
          };
          res.statusCode = 200;
          res.headers = { "content-type": "application/octet-stream" };
          res.setEncoding = () => undefined;
          res.resume = () => undefined;
          cb(res);
          // 两段共 ~1.17 MiB > 1 MiB 上限：第二段触发截断
          queueMicrotask(() => {
            res.emit("data", Buffer.alloc(600 * 1024, 1));
            res.emit("data", Buffer.alloc(600 * 1024, 2));
            res.emit("end");
          });
        });
      };
      req.destroy = () => {
        destroyed.push(true);
      };
      return req;
    });
    const { sessionId } = await openImagePreview();
    const result = await invoke("attachments:grantPreviewNetwork", sessionId, "https://public.example.com/big.bin");

    expect(result.status).toBe(502);
    expect(result.body.detail).toMatchObject({ code: "ATTACHMENT_NETWORK_DENIED", message: "超过单次抓取上限" });
    expect(destroyed.length).toBe(1); // 读满上限即断
    expect(result.body.proxy_url).toBeUndefined(); // 超限正文不落缓存、无受限返回面
  });
});

describe("系统打开（system_open）", () => {
  function stubSystemOpen(resolve: Response): void {
    kernelRoute((url, method) => {
      if (method === "POST" && url.endsWith("/validate")) {
        return response(200, {
          attachment: { attachment_id: "att-9", name: "report.pdf", size: 99, mime: "application/pdf", status: "ready" },
        });
      }
      if (method === "POST" && url.endsWith("/grants")) return response(200, { grant_id: "g-6" });
      // 内核要求 system_open grant 先消费再 resolve（system_open_resolve 校验 consumed 行）
      if (method === "POST" && url.endsWith("/grants/consume")) return response(200, { ok: true });
      if (method === "POST" && url.endsWith("/system-open/resolve")) return resolve;
      return undefined;
    });
  }

  it("上传即同意：consume exact path grant 后 shell.openPath；路径不出 main", async () => {
    stubSystemOpen(response(200, { real_path: "/tmp/secret-report.pdf", mime: "application/pdf" }));
    await setDraftOwner();
    const result = await invoke("attachments:openSystem", "att-9");

    expect(result.body.ok).toBe(true);
    expect(JSON.stringify(result)).not.toContain("/tmp/secret-report.pdf");
    expect(mocks.openPath).toHaveBeenCalledTimes(1);
    expect(mocks.openPath).toHaveBeenCalledWith("/tmp/secret-report.pdf");
    const grants = kernelCalls().filter(([, , body]) => body.operation === "system_open");
    expect(grants).toHaveLength(1);
    expect(grants[0][0]).toBe("/v1/chat/attachments/att-9/grants");
    expect(typeof grants[0][2].nonce).toBe("string");
    // 内核契约（T20 归一）：system_open grant 必须先 consume 再 resolve，
    // 否则 system_open_resolve 按 consumed 行校验必拒（ATTACHMENT_STALE）
    const calls = kernelCalls();
    const consumeIndex = calls.findIndex(([url]) => url === "/v1/chat/attachments/att-9/grants/consume");
    const resolveIndex = calls.findIndex(([url]) => url === "/v1/chat/attachments/att-9/system-open/resolve");
    expect(consumeIndex).toBeGreaterThan(-1);
    expect(resolveIndex).toBeGreaterThan(consumeIndex);
    const consume = calls[consumeIndex]?.[2] as Record<string, unknown>;
    expect(consume.grant_id).toBe("g-6");
    expect(typeof consume.nonce).toBe("string");
    expect(consume.nonce).toBe(grants[0][2].nonce); // 签发与消费同一 nonce
    // resolve 不携带 body（内核端点不解析载荷）
    expect(calls[resolveIndex]?.[2]).toEqual({});
  });

  it("resolve 失败不打开文件", async () => {
    stubSystemOpen(response(409, { detail: { code: "ATTACHMENT_STALE" } }));
    await setDraftOwner();
    const result = await invoke("attachments:openSystem", "att-9");
    expect(result.body.ok).toBeFalsy();
    expect(mocks.openPath).not.toHaveBeenCalled();
  });

  it("系统打开 resolve 缺 real_path 时拒绝且不打开文件（不回落旧 path 键）", async () => {
    stubSystemOpen(response(200, { path: "/tmp/secret-report.pdf", mime: "application/pdf" }));
    await setDraftOwner();

    const result = await invoke("attachments:openSystem", "att-9");

    expect(result.status).toBe(502);
    expect(mocks.openPath).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain("/tmp/secret-report.pdf");
  });

  it("跨账号/授权失效（resolve 403/404）拒绝打开且不泄露 exact path", async () => {
    stubSystemOpen(response(403, { detail: { code: "ACCOUNT_MISMATCH" }, path: "/tmp/secret-report.pdf" }));
    await setDraftOwner();
    const forbidden = await invoke("attachments:openSystem", "att-9");
    expect(forbidden.body.ok).toBeFalsy();
    expect(JSON.stringify(forbidden)).not.toContain("/tmp/secret-report.pdf");
    expect(mocks.openPath).not.toHaveBeenCalled();
    stubSystemOpen(response(404, { detail: { code: "ATTACHMENT_NOT_FOUND" }, path: "/tmp/secret-report.pdf" }));
    const missing = await invoke("attachments:openSystem", "att-9");
    expect(missing.body.ok).toBeFalsy();
    expect(JSON.stringify(missing)).not.toContain("/tmp/secret-report.pdf");
    expect(mocks.openPath).not.toHaveBeenCalled();
  });
});

describe("在访达中显示（showInFolder）", () => {
  function stubShowInFolder(resolve: Response): void {
    kernelRoute((url, method) => {
      if (method === "POST" && url.endsWith("/validate")) {
        return response(200, {
          attachment: { attachment_id: "att-9", name: "report.pdf", size: 99, mime: "application/pdf", status: "ready" },
        });
      }
      if (method === "POST" && url.endsWith("/grants")) return response(200, { grant_id: "g-6" });
      if (method === "POST" && url.endsWith("/grants/consume")) return response(200, { ok: true });
      if (method === "POST" && url.endsWith("/system-open/resolve")) return resolve;
      return undefined;
    });
  }

  it("复用 system_open grant：consume 后 resolve 取 real_path → shell.showItemInFolder；路径不出 main", async () => {
    stubShowInFolder(response(200, { real_path: "/tmp/secret-report.pdf", mime: "application/pdf" }));
    await setDraftOwner();

    const result = await invoke("attachments:showInFolder", "att-9");

    expect(result.body.ok).toBe(true);
    expect(JSON.stringify(result)).not.toContain("/tmp/secret-report.pdf");
    expect(mocks.showItemInFolder).toHaveBeenCalledTimes(1);
    expect(mocks.showItemInFolder).toHaveBeenCalledWith("/tmp/secret-report.pdf");
    expect(mocks.openPath).not.toHaveBeenCalled();
    const grants = kernelCalls().filter(([, , body]) => body.operation === "system_open");
    expect(grants).toHaveLength(1);
    expect(typeof grants[0][2].nonce).toBe("string");
    const calls = kernelCalls();
    const consumeIndex = calls.findIndex(([url]) => url === "/v1/chat/attachments/att-9/grants/consume");
    const resolveIndex = calls.findIndex(([url]) => url === "/v1/chat/attachments/att-9/system-open/resolve");
    expect(consumeIndex).toBeGreaterThan(-1);
    expect(resolveIndex).toBeGreaterThan(consumeIndex);
  });

  it("硬拒（denied）拒绝定位：403 且不签发 grant、不调 shell", async () => {
    kernelRoute((url, method) => {
      if (method === "POST" && url.endsWith("/validate")) {
        return response(200, {
          attachment: { attachment_id: "att-pem", name: "key.pem", size: 9, mime: "text/plain", status: "denied" },
        });
      }
      return undefined;
    });
    await setDraftOwner();

    const result = await invoke("attachments:showInFolder", "att-pem");

    expect(result.status).toBe(403);
    expect(result.body.detail).toMatchObject({ code: "ATTACHMENT_DENIED" });
    expect(kernelCalls().filter(([, , body]) => "nonce" in body)).toHaveLength(0);
    expect(mocks.showItemInFolder).not.toHaveBeenCalled();
  });

  it("未登记/不可见附件：透传内核拒绝且不调 shell", async () => {
    kernelRoute((url, method) => {
      if (method === "POST" && url.endsWith("/validate")) {
        return response(404, { detail: { code: "ATTACHMENT_STALE", message: "附件不存在或不属于当前账号" } });
      }
      return undefined;
    });
    await setDraftOwner();

    const result = await invoke("attachments:showInFolder", "att-ghost");

    expect(result.status).toBe(404);
    expect(result.body.detail).toMatchObject({ code: "ATTACHMENT_STALE" });
    expect(kernelCalls().filter(([, , body]) => "nonce" in body)).toHaveLength(0);
    expect(mocks.showItemInFolder).not.toHaveBeenCalled();
  });

  it("resolve 缺 real_path 时拒绝定位（错误映射同系统打开）", async () => {
    stubShowInFolder(response(200, { path: "/tmp/secret-report.pdf", mime: "application/pdf" }));
    await setDraftOwner();

    const result = await invoke("attachments:showInFolder", "att-9");

    expect(result.status).toBe(502);
    expect(mocks.showItemInFolder).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain("/tmp/secret-report.pdf");
  });

  it("复制路径复用 system_open 授权写剪贴板，路径不出 main", async () => {
    stubShowInFolder(response(200, { real_path: "/tmp/secret-report.pdf", mime: "application/pdf" }));
    await setDraftOwner();

    const result = await invoke("attachments:copyPath", "att-9");

    expect(result.status).toBe(200);
    expect(result.body.ok).toBe(true);
    expect(mocks.writeText).toHaveBeenCalledWith("/tmp/secret-report.pdf");
    expect(JSON.stringify(result)).not.toContain("/tmp/secret-report.pdf");
  });

  it("在终端中打开目录复用 system_open 授权并拉起终端，路径不出 main", async () => {
    stubShowInFolder(response(200, { real_path: "/tmp/work/secret-report.pdf", mime: "application/pdf" }));
    await setDraftOwner();

    const result = await invoke("attachments:openInTerminal", "att-9");

    expect(result.status).toBe(200);
    expect(JSON.stringify(result)).not.toContain("/tmp/work");
    expect(mocks.spawn).toHaveBeenCalledTimes(1);
    const call = mocks.spawn.mock.calls[0];
    expect(call?.[2]?.cwd === "/tmp/work" || call?.[1]?.includes("/tmp/work")).toBe(true);
  });
});

describe("下载附件原件（attachments:download）", () => {
  function stubDownload(resolve: Response): void {
    kernelRoute((url, method) => {
      if (method === "POST" && url.endsWith("/validate")) {
        return response(200, {
          attachment: { attachment_id: "att-9", name: "报告.pdf", size: 99, mime: "application/pdf", status: "ready" },
        });
      }
      if (method === "POST" && url.endsWith("/grants")) return response(200, { grant_id: "g-7" });
      if (method === "POST" && url.endsWith("/grants/consume")) return response(200, { ok: true });
      if (method === "POST" && url.endsWith("/system-open/resolve")) return resolve;
      return undefined;
    });
  }

  it("保存对话框取消：canceled=true 且不写盘", async () => {
    stubDownload(response(200, { real_path: "/tmp/secret-report.pdf", mime: "application/pdf" }));
    mocks.showSaveDialog.mockResolvedValue({ canceled: true, filePath: undefined });
    await setDraftOwner();

    const result = await invoke("attachments:download", "att-9");

    expect(result).toMatchObject({ saved: false, path: null, canceled: true });
    expect(mocks.copyFile).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain("/tmp/secret-report.pdf");
  });

  it("写盘失败：saved=false 并给用户语言原因，不泄露路径", async () => {
    stubDownload(response(200, { real_path: "/tmp/secret-report.pdf", mime: "application/pdf" }));
    mocks.showSaveDialog.mockResolvedValue({ canceled: false, filePath: "/tmp/out.pdf" });
    mocks.copyFile.mockRejectedValue(new Error("disk full"));
    await setDraftOwner();

    const result = await invoke("attachments:download", "att-9");

    expect(result).toMatchObject({ saved: false, path: null, canceled: false, detail: "保存失败，请重试" });
    expect(mocks.copyFile).toHaveBeenCalledWith("/tmp/secret-report.pdf", "/tmp/out.pdf");
    expect(JSON.stringify(result)).not.toContain("/tmp/secret-report.pdf");
  });

  it("硬拒（denied）：不签发 grant、不弹保存框、不写盘", async () => {
    kernelRoute((url, method) => {
      if (method === "POST" && url.endsWith("/validate")) {
        return response(200, {
          attachment: { attachment_id: "att-pem", name: "key.pem", size: 9, mime: "text/plain", status: "denied" },
        });
      }
      return undefined;
    });
    await setDraftOwner();

    const result = await invoke("attachments:download", "att-pem");

    expect(result.saved).toBe(false);
    expect(result.canceled).toBe(false);
    expect(mocks.showSaveDialog).not.toHaveBeenCalled();
    expect(mocks.copyFile).not.toHaveBeenCalled();
    expect(kernelCalls().filter(([, , body]) => "nonce" in body)).toHaveLength(0);
  });
});

describe("预览协议边界与知识库预览会话生命周期", () => {
  it("attachment 路径非法百分号编码：干净 400 且不查会话", async () => {
    const denied = await previewFetch("uwork-preview://attachment/%E0%A4%A?session=s1");
    expect(denied.status).toBe(400);
  });

  it("owner 清理（切账号/退出）同时撤销知识库文档预览会话", async () => {
    kernelRoute((url) => {
      if (url === "/v1/kb/kb-1/docs/doc-1/content") {
        return new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { "content-type": "application/pdf" },
        });
      }
      return undefined;
    });
    const issued = issueKbPreviewSession("kb-1", "doc-1");
    const before = await previewFetch(issued.url);
    expect(before.status).toBe(200);
    await setDraftOwner();
    await invoke("attachments:clearOwner");
    const after = await previewFetch(issued.url);
    expect(after.status).toBe(403);
  });
});

describe("owner cleanup 与外链", () => {
  it("cleanupOwner 调内核 owner 级清理端点并广播变更", async () => {
    kernelRoute((url, method) => {
      if (method === "DELETE" && url === "/v1/chat/owners/draft/draft-1/attachments") return response(200, {});
      return undefined;
    });
    await setDraftOwner();
    const result = await invoke("attachments:cleanupOwner");
    expect(result.status).toBe(200);
    expect(mocks.webSend).toHaveBeenCalledWith("attachments:changed", expect.anything());
  });

  it("cleanupOwner 目标＝草稿 owner：草稿→会话迁移后不误删会话附件", async () => {
    const deleted: string[] = [];
    kernelRoute((url, method) => {
      if (method === "DELETE" && url.includes("/attachments")) {
        deleted.push(url);
        return response(200, {});
      }
      return undefined;
    });
    await setDraftOwner();
    // 草稿首轮发送绑定成功：owner 迁到会话
    await invoke("attachments:setOwner", { owner_type: "session", owner_id: "sess-B" });
    const result = await invoke("attachments:cleanupOwner");
    expect(result.status).toBe(200);
    expect(deleted).toEqual(["/v1/chat/owners/draft/draft-1/attachments"]);
  });

  it("clearOwner（切账号/退出）作废草稿 owner：清理无目标", async () => {
    const deleted: string[] = [];
    kernelRoute((url, method) => {
      if (method === "DELETE" && url.includes("/attachments")) {
        deleted.push(url);
        return response(200, {});
      }
      return undefined;
    });
    await setDraftOwner();
    await invoke("attachments:clearOwner");
    const result = await invoke("attachments:cleanupOwner");
    expect(result.status).toBe(409);
    expect(deleted).toEqual([]);
  });

  it("validate/remove 代理内核并投影安全元数据", async () => {
    kernelRoute((url, method) => {
      if (method === "POST" && url === "/v1/chat/attachments/att-x/validate") {
        return response(200, {
          attachment: {
            attachment_id: "att-x",
            name: "v.txt",
            size: 1,
            mime: "text/plain",
            status: "stale",
            real_path: "/tmp/v.txt",
          },
        });
      }
      if (method === "DELETE" && url === "/v1/chat/attachments/att-x") return response(200, {});
      return undefined;
    });
    await setDraftOwner();
    const validated = await invoke("attachments:validate", "att-x");
    expect(validated.body.attachment).toEqual({
      attachment_id: "att-x",
      name: "v.txt",
      size: 1,
      mime: "text/plain",
      status: "stale",
    });
    expect(JSON.stringify(validated)).not.toContain("/tmp/v.txt");
    const removed = await invoke("attachments:remove", "att-x");
    expect(removed.status).toBe(200);
  });

  it("remove 返回体带附件行时经安全投影出 IPC（防内核带 real_path 破线）", async () => {
    kernelRoute((url, method) => {
      if (method === "DELETE" && url === "/v1/chat/attachments/att-del") {
        return response(200, {
          attachment: {
            attachment_id: "att-del",
            name: "d.txt",
            size: 2,
            mime: "text/plain",
            status: "removed",
            real_path: "/tmp/d-secret.txt",
            device_id: "device-1",
            file_identity: "sha256:x",
          },
        });
      }
      return undefined;
    });
    await setDraftOwner();
    const result = await invoke("attachments:remove", "att-del");
    expect(result.body.attachment).toEqual({
      attachment_id: "att-del",
      name: "d.txt",
      size: 2,
      mime: "text/plain",
      status: "removed",
    });
    expect(JSON.stringify(result)).not.toContain("/tmp/d-secret.txt");
    expect(JSON.stringify(result)).not.toContain("file_identity");
  });

  it("cleanupOwner 返回体带附件清单时经安全投影出 IPC", async () => {
    kernelRoute((url, method) => {
      if (method === "DELETE" && url === "/v1/chat/owners/draft/draft-1/attachments") {
        return response(200, {
          attachments: [
            {
              attachment_id: "att-c1",
              name: "c.txt",
              size: 3,
              mime: "text/plain",
              status: "removed",
              real_path: "/tmp/c-secret.txt",
            },
          ],
        });
      }
      return undefined;
    });
    await setDraftOwner();
    const result = await invoke("attachments:cleanupOwner");
    expect(result.body.attachments).toEqual([
      { attachment_id: "att-c1", name: "c.txt", size: 3, mime: "text/plain", status: "removed" },
    ]);
    expect(JSON.stringify(result)).not.toContain("/tmp/c-secret.txt");
  });

  // chat:openExternal 白名单测试随注册位迁入 chat 域（Task 10：main/chat.ts）；
  // attachments.ts 不再注册该通道，避免二次 ipcMain.handle 抛错。
});

describe("编辑内容通道（edit grant）", () => {
  function stubEditContent(): { putBodies: Array<Record<string, unknown>> } {
    const putBodies: Array<Record<string, unknown>> = [];
    kernelRoute((url, method, body) => {
      if (method === "POST" && url === "/v1/chat/attachments/att-e/grants") {
        expect(body.operation).toBe("edit");
        return response(200, { grant_id: "g-edit" });
      }
      if (method === "POST" && url.endsWith("/grants/consume")) return response(200, { ok: true });
      if (method === "GET" && url.startsWith("/v1/chat/attachments/att-e/content?")) {
        return response(200, { content: "# 正文", mime: "text/markdown", size: 5, file_identity: "id-1" });
      }
      if (method === "PUT" && url === "/v1/chat/attachments/att-e/content") {
        putBodies.push(body);
        if (body.base_identity === "id-1") return response(200, { size: 7, file_identity: "id-2" });
        return response(409, { detail: { code: "ATTACHMENT_EDIT_CONFLICT", message: "文件已被外部改动" } });
      }
      return undefined;
    });
    return { putBodies };
  }

  it("editContent：issue+consume edit grant 后读全文；nonce 与 grant 凭据不出 IPC", async () => {
    stubEditContent();
    await setDraftOwner();

    const result = await invoke("attachments:editContent", "att-e");

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      content: "# 正文", mime: "text/markdown", size: 5, file_identity: "id-1",
    });
    expect(JSON.stringify(result)).not.toContain("nonce");
    expect(JSON.stringify(result)).not.toContain("grant_id");
    const getCall = kernelCalls().find(([url]) => url.startsWith("/v1/chat/attachments/att-e/content?"));
    expect(getCall?.[0]).toContain("grant_id=g-edit");
    expect(getCall?.[0]).toContain("nonce=");
  });

  it("saveContent：PUT 携带已消费 edit grant 与 base_identity；成功后需重新进入编辑", async () => {
    const { putBodies } = stubEditContent();
    await setDraftOwner();
    const issued = await invoke("attachments:editContent", "att-e");
    const contentUrl = String(
      kernelCalls().find(([url]) => url.startsWith("/v1/chat/attachments/att-e/content?"))?.[0],
    );
    const grantNonce = new URL(contentUrl, "http://placeholder").searchParams.get("nonce");

    const saved = await invoke("attachments:saveContent", "att-e", "# 新正文", "id-1");

    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ ok: true, size: 7, file_identity: "id-2" });
    expect(putBodies).toHaveLength(1);
    expect(putBodies[0]).toMatchObject({
      grant_id: "g-edit",
      nonce: grantNonce,
      content: "# 新正文",
      base_identity: "id-1",
    });
    expect(JSON.stringify(issued)).not.toContain(String(grantNonce));

    const again = await invoke("attachments:saveContent", "att-e", "# 再改", "id-2");
    expect(again.status).toBe(409);
    expect(putBodies).toHaveLength(1);
  });

  it("文件被外部改动：PUT 409 透出 ATTACHMENT_EDIT_CONFLICT，不静默覆盖", async () => {
    stubEditContent();
    await setDraftOwner();
    await invoke("attachments:editContent", "att-e");

    const conflicted = await invoke("attachments:saveContent", "att-e", "# 新正文", "stale-id");

    expect(conflicted.status).toBe(409);
    expect(conflicted.body.code).toBe("ATTACHMENT_EDIT_CONFLICT");
  });

  it("切 owner 后编辑授权作废", async () => {
    const { putBodies } = stubEditContent();
    await setDraftOwner();
    await invoke("attachments:editContent", "att-e");
    await invoke("attachments:clearOwner");

    const result = await invoke("attachments:saveContent", "att-e", "# 新正文", "id-1");

    expect(result.status).toBe(409);
    expect(putBodies).toHaveLength(0);
  });
});

describe("工具结果全文（显示披露）", () => {
  it("toolResultTextOf 回传全文不截断", () => {
    const big = "x".repeat(20000);
    expect(toolResultTextOf(big)).toBe(big);
    expect(toolResultTextOf([{ type: "text", text: big }])).toBe(big);
  });
});

describe("工作区文件面板通道（W 泳道）", () => {
  it("openSpaceFile 未设 owner 时 409，不触内核", async () => {
    const result = await invoke("attachments:openSpaceFile", "space-1", "材料/报告.txt");
    expect(result.status).toBe(409);
    expect(kernelCalls()).toHaveLength(0);
  });

  it("openSpaceFile 以当前 owner 登记空间文件并安全投影", async () => {
    await setDraftOwner();
    const bodies: Record<string, unknown>[] = [];
    kernelRoute((url, method, body) => {
      if (method === "POST" && url === "/v1/chat/attachments/space-file") {
        bodies.push(body);
        return response(200, {
          attachment: {
            attachment_id: "att-space-1",
            owner_type: "draft",
            owner_id: "draft-1",
            real_path: "/秘密/绝对路径/报告.txt",
            name: "报告.txt",
            size: 12,
            mime: "text/plain",
            status: "ready",
          },
          deduplicated: false,
        });
      }
      return undefined;
    });

    const result = await invoke("attachments:openSpaceFile", "space-1", "材料/报告.txt");

    expect(result.status).toBe(200);
    expect(bodies).toEqual([
      {
        owner_type: "draft",
        owner_id: "draft-1",
        space_id: "space-1",
        rel_path: "材料/报告.txt",
      },
    ]);
    const attachment = result.body.attachment as Record<string, unknown>;
    expect(attachment.attachment_id).toBe("att-space-1");
    expect(attachment.real_path).toBeUndefined(); // 绝对路径不出 main
    expect(mocks.webSend).toHaveBeenLastCalledWith(
      "attachments:changed",
      expect.objectContaining({ owner: OWNER, attachments: [] }),
    );
  });

  it("listSpaceFiles 透传相对路径查询与清单条目", async () => {
    const queries: string[] = [];
    kernelRoute((url, method) => {
      if (method === "GET" && url.startsWith("/v1/spaces/space-1/files?")) {
        queries.push(new URL(url, "http://kernel").searchParams.get("path") ?? "");
        return response(200, {
          path: "材料",
          entries: [
            { name: "子文件.txt", rel_path: "材料/子文件.txt", is_dir: false, size: 3, mime: "text/plain" },
          ],
        });
      }
      return undefined;
    });

    const result = await invoke("attachments:listSpaceFiles", "space-1", "材料");

    expect(result.status).toBe(200);
    expect(queries).toEqual(["材料"]);
    expect(result.body.entries).toEqual([
      { name: "子文件.txt", rel_path: "材料/子文件.txt", is_dir: false, size: 3, mime: "text/plain" },
    ]);
  });

  it("listSpaceFiles 缺参 422", async () => {
    expect((await invoke("attachments:listSpaceFiles", "", "")).status).toBe(422);
    expect((await invoke("attachments:openSpaceFile", "space-1", "")).status).toBe(422);
  });
});

describe("preload 桥", () => {
  it("暴露 attachments 全量桥接口与 chat.openExternal", async () => {
    const api = mocks.bridges.get("uwork") as {
      attachments: Record<string, unknown>;
      chat: Record<string, unknown>;
    };
    expect(Object.keys(api.attachments).sort()).toEqual(
      [
        "cleanupOwner",
        "clearOwner",
        "closePreview",
        "copyPath",
        "download",
        "editContent",
        "grantPreviewNetwork",
        "list",
        "listSpaceFiles",
        "onChanged",
        "openInTerminal",
        "openSpaceFile",
        "openSystem",
        "pick",
        "preview",
        "remove",
        "saveContent",
        "setOwner",
        "showInFolder",
        "validate",
      ].sort(),
    );
    expect(typeof api.chat.openExternal).toBe("function");

    const unsubscribe = (api.attachments.onChanged as (l: () => void) => () => void)(() => undefined);
    expect(mocks.ipcRendererOn).toHaveBeenCalledWith("attachments:changed", expect.any(Function));
    unsubscribe();
    expect(mocks.ipcRendererRemoveListener).toHaveBeenCalledWith("attachments:changed", expect.any(Function));
  });
});
