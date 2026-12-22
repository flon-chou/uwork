// D10a：能力资产图标桥（主进程持登录态读云端图标读取面 → 数据 URL；失败回退 null）。
// 判据：bearer 头与读取面路径正确；仅放行 png/jpg/svg；体积上限；未登录/取图失败回退 null；
// 私有缓存命中不重复取数。

import { beforeEach, describe, expect, it, vi } from "vitest";
import { isTraceId } from "../../shared/safe-ids";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  accountId: "account-a" as string | null,
  bearer: "bearer-token" as string | null,
}));

vi.mock("electron", () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      mocks.handlers.set(channel, handler),
  },
}));
vi.mock("../auth", () => ({
  activeAccountId: () => mocks.accountId,
  currentBearerToken: async () => mocks.bearer,
  authedJsonDirect: vi.fn(),
  kernelTicketJson: vi.fn(),
}));

import { registerCapabilitiesIpc } from "../capabilities";

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x01, 0x02, 0x03]);

function stubFetch(response: {
  ok?: boolean;
  status?: number;
  contentType?: string | null;
  bytes?: Uint8Array;
}): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async () => ({
    ok: response.ok ?? true,
    status: response.status ?? 200,
    headers: { get: () => response.contentType ?? null },
    arrayBuffer: async () => (response.bytes ?? PNG_BYTES).buffer,
  }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function invoke(iconKey: string): Promise<string | null> {
  const handler = mocks.handlers.get("capabilities:iconDataUrl");
  if (handler === undefined) throw new Error("未注册 capabilities:iconDataUrl");
  return await Promise.resolve(handler({}, iconKey) as string | null);
}

describe("capabilities:iconDataUrl", () => {
  beforeEach(() => {
    mocks.handlers.clear();
    mocks.accountId = "account-a";
    mocks.bearer = "bearer-token";
    registerCapabilitiesIpc();
  });

  it("登录态读取图标资产并返回数据 URL（带 bearer，路径为图标读取面）", async () => {
    const fetchMock = stubFetch({ contentType: "image/png" });
    const dataUrl = await invoke("icon-png-1");
    expect(dataUrl).toBe(`data:image/png;base64,${Buffer.from(PNG_BYTES).toString("base64")}`);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/api/v1/capability-icons/icon-png-1");
    const headers = new Headers(init.headers);
    expect(headers.get("authorization")).toBe("Bearer bearer-token");
    expect(isTraceId(headers.get("x-uwork-trace-id"))).toBe(true);
  });

  it("私有缓存命中不重复取数", async () => {
    const fetchMock = stubFetch({ contentType: "image/png" });
    const first = await invoke("icon-cache-1");
    const second = await invoke("icon-cache-1");
    expect(second).toBe(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("未登录／会话失效／键非法一律回退 null 且不取数", async () => {
    const fetchMock = stubFetch({ contentType: "image/png" });
    mocks.accountId = null;
    expect(await invoke("icon-none-1")).toBeNull();
    mocks.accountId = "account-a";
    mocks.bearer = null;
    expect(await invoke("icon-none-2")).toBeNull();
    expect(await invoke("../etc/passwd")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("取图失败／类型非法／空体／超限一律回退 null", async () => {
    stubFetch({ ok: false, status: 404 });
    expect(await invoke("icon-fail-1")).toBeNull();
    stubFetch({ contentType: "text/html" });
    expect(await invoke("icon-fail-2")).toBeNull();
    stubFetch({ contentType: "image/png", bytes: new Uint8Array(0) });
    expect(await invoke("icon-fail-3")).toBeNull();
    stubFetch({ contentType: "image/png", bytes: new Uint8Array(600 * 1024) });
    expect(await invoke("icon-fail-4")).toBeNull();
  });
});
