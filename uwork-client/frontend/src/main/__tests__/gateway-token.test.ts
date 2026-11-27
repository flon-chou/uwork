// 网关令牌密文、凭证占位与首轮建会话（US-CLI-22/29/52/83）。

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  decryptGatewayToken,
  encryptGatewayToken,
  issueGatewayToken,
  revokeGatewayToken,
} from "../gateway-token";
import {
  buildCredentialUpsert,
  ensureGatewayCredential,
  gatewayCredentialId,
} from "../gateway-credential";
import { planChatEntry, resolveDefaultModel } from "../chat-sidebar";

let dir: string | null = null;
function tempRoot(): string {
  dir = mkdtempSync(path.join(tmpdir(), "uwork-gateway-"));
  return dir;
}
afterEach(() => {
  if (dir !== null) rmSync(dir, { recursive: true, force: true });
  dir = null;
});

const encrypt = async (value: string) => Buffer.from(value.split("").reverse().join(""));
const decrypt = async (value: Buffer) => value.toString().split("").reverse().join("");

describe("网关令牌", () => {
  it("密文文件不含明文且可解回", async () => {
    const root = tempRoot();
    await encryptGatewayToken(root, "acct-a", { id: "gt-a", token: "secret-token" }, encrypt);
    const raw = readFileSync(path.join(root, "gateway-tokens", "acct-a.enc"));
    expect(raw.toString()).not.toContain("secret-token");
    await expect(decryptGatewayToken(root, "acct-a", decrypt)).resolves.toEqual({
      id: "gt-a", token: "secret-token",
    });
  });

  it("安全存储不可用时不落盘", async () => {
    const root = tempRoot();
    await expect(async () => {
      await encryptGatewayToken(root, "acct-a", { id: "gt-a", token: "s" },
        async () => { throw new Error("unavailable"); });
    }).rejects.toThrow("unavailable");
    expect(() => readFileSync(path.join(root, "gateway-tokens", "acct-a.enc"))).toThrow();
  });

  it("重签先推送新状态再吊销旧令牌，404 视为已吊销", async () => {
    const calls: string[] = [];
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      return new Response(JSON.stringify(url.includes("gateway-tokens/")
        ? {} : { id: "gt-new", token: "new-secret" }), {
        status: url.includes("gt-old") ? 404 : 200,
      });
    });
    const push = vi.fn(async () => { calls.push("PUSH"); });
    const token = await issueGatewayToken("acct-a", "http://cloud", "login", "device-a", fetchFn, push,
      { id: "gt-old", token: "old-secret" });
    expect(token).toEqual({ id: "gt-new", token: "new-secret" });
    expect(calls).toEqual([
      "POST http://cloud/api/v1/gateway-tokens", "PUSH",
      "DELETE http://cloud/api/v1/gateway-tokens/gt-old",
    ]);
  });

  it("吊销失败显式上报且不静默成功", async () => {
    const fetchFn = vi.fn(async (url: string) => new Response(JSON.stringify(
      url.includes("gateway-tokens/") ? {} : { id: "gt-new", token: "new-secret" },
    ), { status: url.includes("gateway-tokens/") ? 500 : 200 }));
    await expect(issueGatewayToken("acct-a", "http://cloud", "login", "device-a", fetchFn,
      async () => {}, { id: "gt-old", token: "old-secret" })).rejects.toThrow("吊销失败");
  });

  it("删除账号令牌文件", async () => {
    const root = tempRoot();
    await encryptGatewayToken(root, "acct-a", { id: "gt-a", token: "s" }, encrypt);
    revokeGatewayToken(root, "acct-a");
    expect(() => readFileSync(path.join(root, "gateway-tokens", "acct-a.enc"))).toThrow();
  });
});

describe("网关凭证引导", () => {
  it("无凭证创建占位凭证", async () => {
    const request = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/credential/" && init?.method !== "GET") {
        return { status: 201, body: { credential_id: "cred-a" } };
      }
      if (init?.method === "GET") return { status: 200, body: { credentials: [] } };
      return { status: 200, body: {} };
    });
    expect(await ensureGatewayCredential(request, "http://cloud")).toBe("cred-a");
    const body = JSON.parse(String(request.mock.calls[1]?.[1]?.body));
    expect(body.data.api_key).toBe("uwork-runtime-gateway-token");
  });

  it("存量明文凭证原位 PATCH 为占位串", async () => {
    const request = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/credential/" && init?.method !== "GET") {
        return { status: 201, body: { credential_id: "cred-a" } };
      }
      if (init?.method === "GET") return { status: 200, body: { credentials: [
        { credential_id: "cred-a", type: "uwork_gateway_credential", api_key: "plain-secret" },
      ] } };
      return { status: 200, body: {} };
    });
    expect(await ensureGatewayCredential(request, "http://cloud")).toBe("cred-a");
    expect(request.mock.calls[1]?.[0]).toBe("/credential/cred-a");
    expect(JSON.parse(String(request.mock.calls[1]?.[1]?.body)).data.api_key)
      .toBe("uwork-runtime-gateway-token");
  });

  it("PATCH 失败即停，不复用明文", async () => {
    const request = vi.fn(async (_url: string, init?: RequestInit) => init?.method === "GET"
      ? { status: 200, body: { credentials: [
        { credential_id: "cred-a", type: "uwork_gateway_credential", api_key: "plain-secret" },
      ] } }
      : { status: 500, body: { detail: "failed" } });
    await expect(ensureGatewayCredential(request, "http://cloud")).rejects.toThrow();
  });

  it("纯决策识别网关凭证并构造完整请求体", () => {
    expect(gatewayCredentialId({ credentials: [
      { credential_id: "other", type: "openai_credential" },
      { credential_id: "cred-a", type: "uwork_gateway_credential" },
    ] })).toBe("cred-a");
    expect(buildCredentialUpsert("http://cloud").data.base_url)
      .toBe("http://cloud/api/v1/model-gateway/v1");
  });
});

describe("会话进入与默认模型", () => {
  it("fresh 和指定空空间只返回草稿，不创建", () => {
    const context = { sessions: ["s-a"], bindings: new Map([["s-a", "space-a"]]) };
    expect(planChatEntry({ fresh: true }, context)).toEqual({ action: "draft" });
    expect(planChatEntry({ spaceId: "space-b" }, context)).toEqual({ action: "draft" });
  });

  it("既有会话复用且不改归属", () => {
    const context = { sessions: ["s-a"], bindings: new Map([["s-a", "space-a"]]) };
    expect(planChatEntry({ spaceId: "space-a" }, context))
      .toEqual({ action: "reuse", session_id: "s-a" });
  });

  it("默认模型按账号取值并重新校验组织策略", () => {
    const catalog = [{ id: "m-a" }, { id: "m-b" }, { id: "m-c" }];
    expect(resolveDefaultModel(catalog, "m-b", { allowed: null })).toBe("m-b");
    expect(resolveDefaultModel(catalog, "m-b", { allowed: ["m-c"] })).toBe("m-c");
    expect(resolveDefaultModel(catalog, "gone", { allowed: null })).toBe("m-a");
  });
});
