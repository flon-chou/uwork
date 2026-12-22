/**
 * 模型默认配置 IPC：内核本地 GET /v1/model-defaults（票据通道，形制沿 kb.ts）。
 * 只读展示账号级记忆模型与向量模型状态；渲染层零 electron 导入（GUARDRAIL-14）。
 */

import { ipcMain } from "electron";
import { activeAccountId, currentBearerToken, supervisor } from "./auth";

export function registerModelDefaultsIpc(): void {
  ipcMain.handle("modelDefaults:get", async () => {
    const accountId = activeAccountId();
    if (accountId === null) return { status: 401, body: { detail: "未登录" } };
    const token = await currentBearerToken();
    let response: Response;
    try {
      response = await supervisor.request("/v1/model-defaults", {
        headers: {
          accept: "application/json",
          ...(token === null ? {} : { authorization: `Bearer ${token}` }),
          "x-uwork-kernel-ticket": supervisor.ticket(accountId),
        },
      });
    } catch {
      return { status: 503, body: { detail: "内核未启动或不可达" } };
    }
    const text = await response.text();
    let parsed: Record<string, unknown> = {};
    if (text) {
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        parsed = { detail: text };
      }
    }
    return { status: response.status, body: parsed };
  });
}
