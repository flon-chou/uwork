// CRED2 主进程凭证推送回归：
// B1 切号代际放弃（推送前/发送后）；B4 per-account 串行与清标记不回写旧条目；M3 有界退避补推。
// CRED3：M1 登录落定前 onReady 补推既有凭证 / 迟到回调不推旧账号；M3 内核刷新失败保留 pending。

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  account: "acct-a" as string | null,
  supervisor: {
    account: "acct-a" as string | null,
    onReady: undefined as ((accountId: string | null) => Promise<void>) | undefined,
  },
  userData: "",
  push: vi.fn<(path: string, body?: unknown) => Promise<{ status: number; body: unknown }>>(
    async () => ({ status: 200, body: {} }),
  ),
  declarations: [
    {
      capability_id: "cap1",
      mcp_type: "http",
      injectable: true,
      keys: [
        {
          key: "API_KEY",
          name: "X-API-Key",
          key_ref: "uwork:connector:cap1:API_KEY",
          target: "header",
        },
        {
          key: "TRACE_KEY",
          name: "X-Trace",
          key_ref: "uwork:connector:cap1:TRACE_KEY",
          target: "header",
        },
      ],
    },
  ],
}));

vi.mock("electron", () => ({
  app: { getPath: () => mocks.userData },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      mocks.handlers.set(channel, handler),
  },
  safeStorage: {
    encryptStringAsync: async (value: string) => Buffer.from(value, "utf8"),
    decryptStringAsync: async (value: Buffer) => ({ result: value.toString("utf8") }),
    isAsyncEncryptionAvailable: async () => true,
  },
}));

vi.mock("../auth", () => ({
  activeAccountId: () => mocks.account,
  kernelTicketJson: mocks.push,
  supervisor: mocks.supervisor,
}));

vi.mock("../paths", () => ({
  dataRoot: () => mocks.userData,
  managedBinDir: () => path.join(mocks.userData, "managed-bin"),
}));

import { registerCapabilitiesSecretsIpc } from "../capabilities-secrets";
import { readConnectorSecrets, writeConnectorSecrets } from "../connector-secrets-store";

const decrypt = async (value: Buffer) => value.toString("utf8");

async function invokeSet(keyRef: string, value: string): Promise<Record<string, unknown>> {
  const handler = mocks.handlers.get("capabilities:secrets:set");
  if (handler === undefined) throw new Error("未注册 capabilities:secrets:set");
  return await Promise.resolve(handler({}, {
    capability_id: "cap1",
    key_ref: keyRef,
    value,
  }) as Record<string, unknown>);
}

/** 内核桩：GET（无 body）＝声明面；POST（有 body）＝凭证推送。 */
function kernelMock(
  pushHandler: (body: unknown) => Promise<{ status: number; body: unknown }>,
) {
  return vi.fn(async (requestPath: string, body?: unknown) => (
    body === undefined && requestPath === "/v1/connector-secrets"
      ? { status: 200, body: { connectors: mocks.declarations } }
      : pushHandler(body)
  ));
}

async function storedState() {
  return readConnectorSecrets(mocks.userData, "acct-a", "acct-a", decrypt);
}

describe("capabilities:secrets 推送（CRED2）", () => {
  beforeEach(() => {
    mocks.handlers.clear();
    mocks.account = "acct-a";
    mocks.supervisor.account = "acct-a";
    mocks.supervisor.onReady = undefined;  // 每个用例独立 onReady 链，避免跨用例叠加
    mocks.userData = mkdtempSync(path.join(tmpdir(), "uw-cred3-"));
    writeFileSync(path.join(mocks.userData, "device.json"), JSON.stringify({
      public_key_fingerprint: "fp",
      accounts: { "acct-a": { device_id: "acct-a" } },
    }), "utf8");
    mocks.push.mockReset();
    mocks.push.mockImplementation(kernelMock(async () => ({ status: 200, body: {} })));
    registerCapabilitiesSecretsIpc();
  });

  afterEach(async () => {
    // 收尾：成功补推一次，取消退避定时器并清 pending，避免跨用例串扰
    mocks.push.mockImplementation(kernelMock(async () => ({ status: 200, body: {} })));
    await mocks.supervisor.onReady?.("acct-a");
    rmSync(mocks.userData, { recursive: true, force: true });
  });

  it("device.json 缺失时拒绝读写连接器凭证，不回落账号 ID", async () => {
    rmSync(path.join(mocks.userData, "device.json"));
    await expect(invokeSet("uwork:connector:cap1:API_KEY", "sk-no-device"))
      .rejects.toThrow(/设备身份未登记/);
  });

  it("B1：内核账号与载荷账号不一致——放弃推送（零凭证出网）并保留待补推", async () => {
    mocks.supervisor.account = "acct-b";  // 切号中：内核已是 B，载荷是 A
    const result = await invokeSet("uwork:connector:cap1:API_KEY", "secret-a");
    expect(result.body).toMatchObject({ status: "configured", pushed: false });
    // 只有声明面 GET（无 body），推送 POST（带 body）未发生
    expect(mocks.push.mock.calls.every(call => call[1] === undefined)).toBe(true);
    expect((await storedState()).pendingPush).toBe(true);
  });

  it("B1：发送后切号——结果不作数、不清 pending", async () => {
    mocks.push.mockImplementation(kernelMock(async () => {
      mocks.account = "acct-b";  // 推送应答返回前切号
      return { status: 200, body: {} };
    }));
    mocks.account = "acct-a";
    const result = await invokeSet("uwork:connector:cap1:API_KEY", "secret-a");
    expect(result.body).toMatchObject({ pushed: false });
    expect((await storedState()).pendingPush).toBe(true);
  });

  it("B4：并发录入按账号串行——两次推送不丢键，pending 清除不回写旧条目", async () => {
    let pushCount = 0;
    mocks.push.mockImplementation(kernelMock(async () => {
      pushCount += 1;
      // 首次推送失败（留下 pending），第二次成功
      if (pushCount === 1) {
        await new Promise(resolve => setTimeout(resolve, 20));
        return { status: 502, body: {} };
      }
      await new Promise(resolve => setTimeout(resolve, 10));
      return { status: 200, body: {} };
    }));

    const first = invokeSet("uwork:connector:cap1:API_KEY", "secret-a");
    const second = invokeSet("uwork:connector:cap1:TRACE_KEY", "secret-b");
    const results = await Promise.all([first, second]);
    expect(results.map(result => (result.body as { pushed: boolean }).pushed))
      .toEqual([false, true]);

    const state = await storedState();
    expect(Object.keys(state.entries).sort()).toEqual([
      "uwork:connector:cap1:API_KEY",
      "uwork:connector:cap1:TRACE_KEY",
    ]);
    expect(state.pendingPush).toBe(false);  // 清标记按新读条目回写，两条键都在
  });

  it("M3：推送失败后有界退避补推，成功即清 pending", async () => {
    vi.useFakeTimers();
    try {
      let fail = true;
      mocks.push.mockImplementation(kernelMock(async () => (
        fail ? { status: 502, body: {} } : { status: 200, body: {} }
      )));
      const result = await invokeSet("uwork:connector:cap1:API_KEY", "secret-a");
      expect((result.body as { pushed: boolean }).pushed).toBe(false);
      expect((await storedState()).pendingPush).toBe(true);

      // 5s 后第一次退避重试：仍失败 → 保留 pending
      await vi.advanceTimersByTimeAsync(5_000);
      expect((await storedState()).pendingPush).toBe(true);

      // 恢复后下一次退避（15s 档）成功 → 清 pending
      fail = false;
      await vi.advanceTimersByTimeAsync(15_000);
      expect((await storedState()).pendingPush).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("M3：内核刷新失败（502 refresh_failed）→ 保留 pending 退避重试，成功才清标记", async () => {
    vi.useFakeTimers();
    try {
      let fail = true;
      mocks.push.mockImplementation(kernelMock(async () => (
        fail
          ? {
            status: 502,
            body: {
              status: "refresh_failed",
              assembly: { applied: [], removed: [], errors: [
                { capability_id: "cap1", message: "凭证注入失败", refresh: true }] },
            },
          }
          : { status: 200, body: {} }
      )));
      const result = await invokeSet("uwork:connector:cap1:API_KEY", "secret-a");
      expect((result.body as { pushed: boolean }).pushed).toBe(false);
      expect((await storedState()).pendingPush).toBe(true);

      // 内核仍未恢复：下一次退避不清标记
      await vi.advanceTimersByTimeAsync(5_000);
      expect((await storedState()).pendingPush).toBe(true);

      fail = false;
      await vi.advanceTimersByTimeAsync(15_000);
      expect((await storedState()).pendingPush).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("M1：登录落定前 onReady 按内核运行时账号补推既有凭证", async () => {
    await writeConnectorSecrets(
      mocks.userData, "acct-a", "acct-a",
      { "uwork:connector:cap1:API_KEY": { value: "existing", updated_at: "t" } },
      async value => Buffer.from(value, "utf8"),
    );
    mocks.account = null;                 // 登录窗口：active 尚未落定
    mocks.supervisor.account = "acct-a";  // 内核运行时已是该账号

    await mocks.supervisor.onReady?.("acct-a");

    const pushCall = mocks.push.mock.calls.find(call => call[1] !== undefined);
    expect(pushCall?.[1]).toEqual({
      secrets: { "uwork:connector:cap1:API_KEY": "existing" },
    });
    // B1：载荷账号作为 expectedAccountId 交给内核票据强校
    expect((pushCall as unknown[] | undefined)?.[3]).toBe("acct-a");
    expect((await storedState()).pendingPush).toBe(false);
  });

  it("M1：迟到的就绪回调（运行时已切走）不把旧账号凭证推给新内核", async () => {
    await writeConnectorSecrets(
      mocks.userData, "acct-a", "acct-a",
      { "uwork:connector:cap1:API_KEY": { value: "existing", updated_at: "t" } },
      async value => Buffer.from(value, "utf8"),
    );
    mocks.account = "acct-a";
    mocks.supervisor.account = "acct-b";  // 运行时已被切到他账号

    await mocks.supervisor.onReady?.("acct-a");

    expect(mocks.push).not.toHaveBeenCalled();  // 连声明面都不触达，零跨账号出网
  });
});